import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  botId,
  roomId,
  type BotRecord,
  type MemoryRef,
  type MemoryScope,
  type MemorySurfacePort,
  type RoomRecord,
  type SourceRef,
} from '@exodus/protocol'
import { memoryScopeKey } from '../shell/memory-popover-query.ts'
import type { MemoryFocus } from '../shell/route-state.ts'
import {
  layoutMemoryGraph,
  type GraphLayoutResult,
  type GraphPosition,
} from './memory-graph-layout.ts'
import {
  createMemoryGraphController,
  type MemoryGraphState,
} from './memory-graph-query.ts'

export type MemoryScopeKind = 'bot' | 'room_shared' | 'user_admin'

function initialScopeKind(focus: MemoryFocus | undefined): MemoryScopeKind {
  return focus ? focus.scope.kind : 'bot'
}

function initialBotSelection(focus: MemoryFocus | undefined, bots: readonly BotRecord[]): string {
  if (focus?.scope.kind === 'bot') return focus.scope.botId
  return bots[0]?.botId ?? ''
}

function initialRoomSelection(focus: MemoryFocus | undefined, rooms: readonly RoomRecord[]): string {
  if (focus?.scope.kind === 'room_shared') return focus.scope.roomId
  return rooms[0]?.roomId ?? ''
}

export function useMemoryGraph({
  bots,
  rooms,
  memoryPort,
  focus,
  enabled = true,
  reloadEpoch = 0,
}: {
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
  readonly memoryPort: MemorySurfacePort
  readonly focus: MemoryFocus | undefined
  readonly enabled?: boolean
  readonly reloadEpoch?: number
}) {
  const activeBots = useMemo(
    () => bots.filter(b => b.lifecycleState === 'active'),
    [bots],
  )
  const activeRooms = useMemo(
    () => rooms.filter(r => r.lifecycleState === 'active'),
    [rooms],
  )

  const [scopeKind, setScopeKind] = useState<MemoryScopeKind>(() => initialScopeKind(focus))
  const [selectedBotId, setSelectedBotId] = useState<string>(() => initialBotSelection(focus, activeBots))
  const [selectedRoomId, setSelectedRoomId] = useState<string>(() => initialRoomSelection(focus, activeRooms))
  const [appliedFocusRef, setAppliedFocusRef] = useState<MemoryRef | null>(() => focus?.memoryRef ?? null)
  const [centerTargetRef, setCenterTargetRef] = useState<MemoryRef | null>(null)
  const [centerRevision, setCenterRevision] = useState(0)

  const focusSignature = focus ? `${memoryScopeKey(focus.scope)}|${focus.memoryRef ?? ''}` : ''
  const lastFocusSigRef = useRef<string>(focusSignature)
  useEffect(() => {
    if (!focus || focusSignature === lastFocusSigRef.current) return
    lastFocusSigRef.current = focusSignature
    setScopeKind(focus.scope.kind)
    if (focus.scope.kind === 'bot') setSelectedBotId(focus.scope.botId)
    if (focus.scope.kind === 'room_shared') setSelectedRoomId(focus.scope.roomId)
    setAppliedFocusRef(focus.memoryRef)
  }, [focus, focusSignature])

  const effectiveBotId = activeBots.some(b => b.botId === selectedBotId)
    ? selectedBotId
    : (activeBots[0]?.botId ?? '')
  const effectiveRoomId = activeRooms.some(r => r.roomId === selectedRoomId)
    ? selectedRoomId
    : (activeRooms[0]?.roomId ?? '')

  const activeScope: MemoryScope | null = useMemo(() => {
    if (scopeKind === 'room_shared') {
      return effectiveRoomId ? { kind: 'room_shared', roomId: roomId(effectiveRoomId) } : null
    }
    if (scopeKind === 'user_admin') {
      return { kind: 'user_admin', lens: { kind: 'all' } }
    }
    if (effectiveBotId) {
      return { kind: 'bot', botId: botId(effectiveBotId) }
    }
    return { kind: 'user_admin', lens: { kind: 'all' } }
  }, [scopeKind, effectiveBotId, effectiveRoomId])

  const activeScopeKey = activeScope ? memoryScopeKey(activeScope) : 'empty-room'
  const controller = useMemo(() => createMemoryGraphController(memoryPort), [memoryPort])
  const sessionRef = useRef<ReturnType<typeof controller.start> | null>(null)
  const [graphState, setGraphState] = useState<MemoryGraphState | null>(null)

  const positionsRef = useRef<ReadonlyMap<string, GraphPosition>>(new Map())
  const positionsScopeRef = useRef<string>(activeScopeKey)

  useEffect(() => {
    if (!enabled || !activeScope) {
      sessionRef.current?.cancel()
      sessionRef.current = null
      setGraphState(null)
      return
    }
    const targetRef = appliedFocusRef
    const session = controller.start(activeScope, targetRef, next => {
      setGraphState(next)
    })
    sessionRef.current = session
    void session.loadInitial().then(() => {
      if (targetRef) {
        void session.loadDetail(targetRef)
      }
    })
    return () => {
      session.cancel()
      if (sessionRef.current === session) sessionRef.current = null
    }
  }, [controller, activeScope, appliedFocusRef, enabled, reloadEpoch])

  const layout: GraphLayoutResult = useMemo(() => {
    const existingPositions = positionsScopeRef.current === activeScopeKey
      ? positionsRef.current
      : undefined
    return layoutMemoryGraph({
      nodes: graphState?.nodes ?? [],
      edges: graphState?.edges ?? [],
      focus: graphState?.focus ?? null,
      ...(existingPositions ? { existingPositions } : {}),
    })
  }, [graphState?.nodes, graphState?.edges, graphState?.focus, activeScopeKey])

  useEffect(() => {
    positionsScopeRef.current = activeScopeKey
    positionsRef.current = layout.positions
  }, [activeScopeKey, layout.positions])

  const selectScopeKind = useCallback((kind: MemoryScopeKind) => {
    setAppliedFocusRef(null)
    setScopeKind(kind)
  }, [])

  const selectBot = useCallback((nextBotId: string) => {
    setAppliedFocusRef(null)
    setSelectedBotId(nextBotId)
    setScopeKind('bot')
  }, [])

  const selectRoom = useCallback((nextRoomId: string) => {
    setAppliedFocusRef(null)
    setSelectedRoomId(nextRoomId)
    setScopeKind('room_shared')
  }, [])

  const expandAndInspect = useCallback((ref: MemoryRef) => {
    const session = sessionRef.current
    if (!session) return
    void session.expandNode(ref)
    void session.loadDetail(ref)
  }, [])

  const locateMemory = useCallback((ref: MemoryRef) => {
    const session = sessionRef.current
    if (!session) return
    const loaded = graphState?.nodes.some(n => n.memoryRef === ref) ?? false
    if (loaded) {
      void session.loadDetail(ref)
      setCenterTargetRef(ref)
      setCenterRevision(c => c + 1)
    } else {
      void session.focusGraph(ref).then(() => {
        setCenterTargetRef(ref)
        setCenterRevision(c => c + 1)
      })
      void session.loadDetail(ref)
    }
  }, [graphState?.nodes])

  const searchMemory = useCallback((query: string) => {
    void sessionRef.current?.search(query)
  }, [])

  const openDetail = useCallback((ref: MemoryRef) => {
    void sessionRef.current?.loadDetail(ref)
  }, [])

  const closeDetail = useCallback(() => {
    sessionRef.current?.closeDetail()
  }, [])

  const openExternalSource = useCallback((ref: SourceRef) => {
    void sessionRef.current?.loadSource(ref)
  }, [])

  const closeSource = useCallback(() => {
    sessionRef.current?.closeSource()
  }, [])

  return {
    activeBots,
    activeRooms,
    scopeKind,
    effectiveBotId,
    effectiveRoomId,
    activeScope,
    graphState,
    layout,
    centerTargetRef,
    centerRevision,
    selectScopeKind,
    selectBot,
    selectRoom,
    expandAndInspect,
    locateMemory,
    searchMemory,
    openDetail,
    closeDetail,
    openExternalSource,
    closeSource,
  }
}
