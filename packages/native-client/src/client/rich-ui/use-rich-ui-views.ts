import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ExodusHostPort, RichUiScopeRef, RichUiView } from '@exodus/protocol'
import { useSurfaces } from '../data/surfaces.tsx'

type ScopeCacheEntry = {
  views: readonly RichUiView[]
  loaded: boolean
  loading: boolean
  error: string | null
  inflight: Promise<void> | null
  listeners: Set<() => void>
}

const cachesByPort = new WeakMap<ExodusHostPort, Map<string, ScopeCacheEntry>>()

function scopeCacheKey(scope: RichUiScopeRef): string {
  return scope.kind === 'binding' ? `binding:${scope.bindingId}` : `room:${scope.roomId}`
}

function getScopeEntry(port: ExodusHostPort, key: string): ScopeCacheEntry {
  let map = cachesByPort.get(port)
  if (map === undefined) {
    map = new Map()
    cachesByPort.set(port, map)
  }
  let entry = map.get(key)
  if (entry === undefined) {
    entry = { views: [], loaded: false, loading: false, error: null, inflight: null, listeners: new Set() }
    map.set(key, entry)
  }
  return entry
}

function notify(entry: ScopeCacheEntry): void {
  for (const listener of entry.listeners) listener()
}

function loadScopeViews(port: ExodusHostPort, scope: RichUiScopeRef, force = false): void {
  const key = scopeCacheKey(scope)
  const entry = getScopeEntry(port, key)
  if (entry.inflight !== null) return
  if (!force && entry.loaded && entry.error === null) return

  entry.loading = true
  entry.error = null
  notify(entry)

  entry.inflight = port.request('richUiViews', { scope }).then(
    views => {
      entry.views = views
      entry.loaded = true
      entry.loading = false
      entry.error = null
      entry.inflight = null
      notify(entry)
    },
    err => {
      entry.loading = false
      entry.error = err instanceof Error ? err.message : 'failed to load rich UI views'
      entry.inflight = null
      notify(entry)
    },
  )
}

export function useRichUiViews(
  scope: RichUiScopeRef | null,
  messageId: string,
): {
  readonly views: readonly RichUiView[]
  readonly loading: boolean
  readonly error: string | null
  readonly refresh: () => void
} {
  const { hostPort } = useSurfaces()
  const key = scope ? scopeCacheKey(scope) : null
  const stableScope = useMemo(
    () => (scope ? (scope.kind === 'binding' ? { kind: 'binding' as const, bindingId: scope.bindingId } : { kind: 'room' as const, roomId: scope.roomId }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )
  const [, setVersion] = useState(0)

  useEffect(() => {
    if (!stableScope || !key) return
    const entry = getScopeEntry(hostPort, key)
    const onChange = () => setVersion(v => v + 1)
    entry.listeners.add(onChange)
    loadScopeViews(hostPort, stableScope, false)
    return () => {
      entry.listeners.delete(onChange)
    }
  }, [hostPort, key, stableScope])

  const refresh = useCallback(() => {
    if (!stableScope) return
    loadScopeViews(hostPort, stableScope, true)
  }, [hostPort, stableScope])

  const entry = key ? getScopeEntry(hostPort, key) : null
  const matching = useMemo(() => {
    if (!entry || !scope) return []
    return entry.views.filter(view => {
      const scopeMatch = scope.kind === 'binding'
        ? view.bindingId === scope.bindingId
        : (view.audience.kind === 'room_shared' && view.audience.roomId === scope.roomId) || view.anchorScope.roomMessageId !== null
      if (!scopeMatch) return false
      return view.anchorScope.messageIds.includes(messageId) || view.anchorScope.roomMessageId === messageId
    })
  }, [entry, entry?.views, messageId, scope])

  return {
    views: matching,
    loading: entry?.loading ?? false,
    error: entry?.error ?? null,
    refresh,
  }
}
