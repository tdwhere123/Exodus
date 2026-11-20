import { useLayoutEffect, useRef, useState } from 'react'
import type { MemoryScope, MemorySurfacePort } from '@exodus/protocol'
import { createMemoryPopoverQuery, type MemoryPopoverQueryState } from './memory-popover-query.ts'

type MemoryPopoverQuery = ReturnType<typeof createMemoryPopoverQuery>
type QuerySession = ReturnType<MemoryPopoverQuery['start']>

export function useMemoryPopoverQuery(
  port: MemorySurfacePort, view: { readonly scope: MemoryScope } | null, routeKey: string, query: string,
) {
  type Response = {
    readonly port: MemorySurfacePort
    readonly view: typeof view
    readonly routeKey: string
    readonly query: string
    readonly state: MemoryPopoverQueryState
  }
  const [response, setResponse] = useState<Response | null>(null)
  const controllerRef = useRef<{
    readonly port: MemorySurfacePort
    readonly controller: MemoryPopoverQuery
  } | null>(null)
  const sessionRef = useRef<QuerySession | null>(null)

  useLayoutEffect(() => {
    if (!view) {
      setResponse(null)
      return
    }
    if (controllerRef.current?.port !== port) {
      controllerRef.current = { port, controller: createMemoryPopoverQuery(port) }
    }
    const trimmed = query.trim()
    const session = controllerRef.current.controller.start(view.scope, trimmed,
      state => setResponse({ port, view, routeKey, query, state }))
    sessionRef.current = session
    const timer = trimmed ? setTimeout(() => { void session.loadFirst() }, 250) : null
    if (timer === null) void session.loadFirst()
    return () => {
      if (timer !== null) clearTimeout(timer)
      session.cancel()
      sessionRef.current = null
    }
  }, [port, view, routeKey, query])

  const current = response?.port === port && response.view === view
    && response.routeKey === routeKey && response.query === query ? response.state : null
  return {
    result: current?.result ?? null,
    loadingMore: current?.loadingMore ?? false,
    loadMore: () => { void sessionRef.current?.loadMore() },
  }
}
