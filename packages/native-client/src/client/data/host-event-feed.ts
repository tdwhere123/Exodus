import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  isTerminalWorkAttemptStatus,
  isTerminalWorkItemStatus,
  type ActionRequiredItem,
  type AlertCounts,
  type BotRecord,
  type DeliveryState,
  type ExodusHostPort,
  type HostEvent,
  type HostEventResyncSnapshot,
  type LatestPreview,
  type ModelEntry,
  type RoomDelivery,
  type RoomMember,
  type RoomMessage,
  type RoomRecord,
  type SessionBinding,
  type WorkAttempt,
  type WorkItem,
  type WorkspaceSettings,
} from '@exodus/protocol'

export type DeliveryProjection = HostEventResyncSnapshot['deliveries'][number]

const POLL_ACTIVE_MS = 1500
const POLL_IDLE_MS = 6000

const EMPTY_SETTINGS: WorkspaceSettings = {
  primaryBotId: null,
  permissionPresetRef: 'workspace-write-ask',
  globalEmergencyStop: false,
  version: 0,
}

const EMPTY_ALERTS: Readonly<Record<string, AlertCounts>> = {}
const EMPTY_BOTS: readonly BotRecord[] = []
const EMPTY_ROOMS: readonly RoomRecord[] = []
const EMPTY_ROOM_MEMBERS: readonly RoomMember[] = []
const EMPTY_BINDINGS: readonly SessionBinding[] = []
const EMPTY_WORK_ITEMS: readonly WorkItem[] = []
const EMPTY_ATTEMPTS: readonly WorkAttempt[] = []
const EMPTY_ACTIONS: readonly ActionRequiredItem[] = []
const EMPTY_DELIVERIES: readonly DeliveryProjection[] = []
const EMPTY_ROOM_DELIVERIES: readonly RoomDelivery[] = []
const EMPTY_ROOM_MESSAGES: readonly RoomMessage[] = []
const EMPTY_PREVIEWS: readonly LatestPreview[] = []
const EMPTY_EVENTS: readonly HostEvent[] = []

type RoomPageCache = Readonly<Record<string, {
  readonly messages: readonly RoomMessage[]
  readonly deliveries: readonly RoomDelivery[]
}>>

function isNonFinalDelivery(state: DeliveryState): boolean {
  return state === 'pending_dispatch' || state === 'unknown_pending_reconcile'
}

export function hasNonFinalHostState(snapshot: HostEventResyncSnapshot | null): boolean {
  if (!snapshot) return false
  if (snapshot.workItems?.some(item => !isTerminalWorkItemStatus(item.status))) return true
  if (snapshot.attempts?.some(attempt => !isTerminalWorkAttemptStatus(attempt.status))) return true
  if (snapshot.actionRequired?.some(item => item.status === 'pending')) return true
  if (snapshot.deliveries.some(item => isNonFinalDelivery(item.deliveryState))) return true
  if (snapshot.roomDeliveries?.some(item => isNonFinalDelivery(item.deliveryState))) return true
  if (snapshot.roomMessages?.some(msg => msg.finalityState === 'streaming')) return true
  return false
}

function mergeRoomMessages(
  snapshotMessages: readonly RoomMessage[],
  roomPages: RoomPageCache,
): Readonly<Record<string, readonly RoomMessage[]>> {
  const byRoom = new Map<string, Map<string, RoomMessage>>()
  const upsert = (msg: RoomMessage) => {
    let map = byRoom.get(msg.roomId)
    if (!map) {
      map = new Map<string, RoomMessage>()
      byRoom.set(msg.roomId, map)
    }
    const existing = map.get(msg.roomMessageId)
    if (!existing || msg.contentVersion > existing.contentVersion || msg.updatedAt >= existing.updatedAt) {
      map.set(msg.roomMessageId, msg)
    }
  }
  for (const msg of snapshotMessages) upsert(msg)
  for (const page of Object.values(roomPages)) {
    for (const msg of page.messages) upsert(msg)
  }
  const out: Record<string, readonly RoomMessage[]> = {}
  for (const [rid, map] of byRoom) {
    out[rid] = [...map.values()].sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt)
  }
  return out
}

function mergeRoomDeliveries(
  snapshotDeliveries: readonly RoomDelivery[],
  roomPages: RoomPageCache,
): {
  readonly all: readonly RoomDelivery[]
  readonly byRoom: Readonly<Record<string, readonly RoomDelivery[]>>
} {
  const byId = new Map<string, RoomDelivery>()
  const upsert = (delivery: RoomDelivery) => {
    const existing = byId.get(delivery.deliveryId)
    if (!existing || delivery.updatedAt >= existing.updatedAt) {
      byId.set(delivery.deliveryId, delivery)
    }
  }
  for (const delivery of snapshotDeliveries) upsert(delivery)
  for (const page of Object.values(roomPages)) {
    for (const delivery of page.deliveries) upsert(delivery)
  }
  const all = [...byId.values()]
  const grouped = new Map<string, RoomDelivery[]>()
  for (const delivery of all) {
    const list = grouped.get(delivery.roomId)
    if (list) list.push(delivery)
    else grouped.set(delivery.roomId, [delivery])
  }
  const byRoom: Record<string, readonly RoomDelivery[]> = {}
  for (const [rid, list] of grouped) byRoom[rid] = list
  return { all, byRoom }
}

export interface UseHostSnapshotOptions {
  readonly hostPort: ExodusHostPort
  readonly refreshEpoch?: number | undefined
  readonly activeRoomId?: string | null | undefined
  readonly onResyncSnapshot?: ((snapshot: HostEventResyncSnapshot) => void) | undefined
}

export interface HostSnapshotState {
  readonly snapshot: HostEventResyncSnapshot | null
  readonly loading: boolean
  readonly loadError: string | null
  readonly instanceId: string | null
  readonly lastSeq: number
  readonly lastEvents: readonly HostEvent[]
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
  readonly roomMembers: readonly RoomMember[]
  readonly bindings: readonly SessionBinding[]
  readonly alerts: Readonly<Record<string, AlertCounts>>
  readonly latestPreviews: readonly LatestPreview[]
  readonly workItems: readonly WorkItem[]
  readonly attempts: readonly WorkAttempt[]
  readonly actionRequired: readonly ActionRequiredItem[]
  readonly deliveries: readonly DeliveryProjection[]
  readonly roomDeliveries: readonly RoomDelivery[]
  readonly roomMessages: readonly RoomMessage[]
  readonly roomMessagesByRoom: Readonly<Record<string, readonly RoomMessage[]>>
  readonly roomDeliveriesByRoom: Readonly<Record<string, readonly RoomDelivery[]>>
  readonly catalog: readonly ModelEntry[]
  readonly settings: WorkspaceSettings
  readonly primaryBotId: string | null
  readonly memoryEngineEpoch: number
  readonly refreshHost: () => Promise<void>
}

export function useHostSnapshot({
  hostPort,
  refreshEpoch = 0,
  activeRoomId = null,
  onResyncSnapshot,
}: UseHostSnapshotOptions): HostSnapshotState {
  const [snapshot, setSnapshot] = useState<HostEventResyncSnapshot | null>(null)
  const [catalog, setCatalog] = useState<readonly ModelEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [lastEvents, setLastEvents] = useState<readonly HostEvent[]>(EMPTY_EVENTS)
  const [memoryEngineEpoch, setMemoryEngineEpoch] = useState(0)
  const [roomPages, setRoomPages] = useState<RoomPageCache>({})

  const cursorRef = useRef<{ seq: number; instanceId: string } | null>(null)
  const inflightPollRef = useRef(false)
  const mountedRef = useRef(true)
  const activeRoomIdRef = useRef<string | null>(activeRoomId)
  const onResyncRef = useRef(onResyncSnapshot)

  activeRoomIdRef.current = activeRoomId
  onResyncRef.current = onResyncSnapshot

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  const fetchActiveRoomPage = useCallback(async (roomId: string | null) => {
    if (!roomId) return
    try {
      const page = await hostPort.request('roomMessages', { roomId, limit: 40 })
      if (!mountedRef.current) return
      setRoomPages(prev => ({
        ...prev,
        [roomId]: { messages: page.messages, deliveries: page.deliveries },
      }))
    } catch {
      // Fall back silently to snapshot projections without logging console errors.
    }
  }, [hostPort])

  const applyResyncSnapshot = useCallback((nextSnapshot: HostEventResyncSnapshot, nextCatalog?: readonly ModelEntry[]) => {
    cursorRef.current = { seq: nextSnapshot.nextSeq, instanceId: nextSnapshot.instanceId }
    setSnapshot(nextSnapshot)
    if (nextCatalog !== undefined) setCatalog(nextCatalog)
    setLoadError(null)
    onResyncRef.current?.(nextSnapshot)
  }, [])

  const refreshHost = useCallback(async () => {
    try {
      const [page, models] = await Promise.all([
        hostPort.request('events', { cursor: { kind: 'resync' } }),
        hostPort.request('catalog', {}),
      ])
      if (!mountedRef.current) return
      if (page.kind === 'resync') {
        applyResyncSnapshot(page.snapshot, models)
      }
      await fetchActiveRoomPage(activeRoomIdRef.current)
    } catch (reason) {
      if (!mountedRef.current) return
      setLoadError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [hostPort, applyResyncSnapshot, fetchActiveRoomPage])

  useEffect(() => {
    void refreshHost()
  }, [refreshHost, refreshEpoch])

  useEffect(() => {
    void fetchActiveRoomPage(activeRoomId)
  }, [activeRoomId, fetchActiveRoomPage])

  const hasNonFinal = useMemo(() => hasNonFinalHostState(snapshot), [snapshot])
  const hasSnapshot = snapshot !== null

  useEffect(() => {
    if (typeof document === 'undefined' || !hasSnapshot) return
    const intervalMs = hasNonFinal ? POLL_ACTIVE_MS : POLL_IDLE_MS
    let timerId: number | null = null

    const clearTimer = () => {
      if (timerId !== null) {
        window.clearTimeout(timerId)
        timerId = null
      }
    }

    const scheduleNext = () => {
      clearTimer()
      if (!mountedRef.current || document.visibilityState !== 'visible') return
      timerId = window.setTimeout(() => { void pollOnce() }, intervalMs)
    }

    const pollOnce = async () => {
      if (!mountedRef.current || document.visibilityState !== 'visible') return
      if (inflightPollRef.current) {
        scheduleNext()
        return
      }
      const cursor = cursorRef.current
      if (!cursor) {
        scheduleNext()
        return
      }
      inflightPollRef.current = true
      try {
        const page = await hostPort.request('events', {
          cursor: { kind: 'seq', seq: cursor.seq, instanceId: cursor.instanceId },
        })
        if (!mountedRef.current) return
        if (page.kind === 'resync') {
          applyResyncSnapshot(page.snapshot)
          await fetchActiveRoomPage(activeRoomIdRef.current)
        } else if (page.instanceId !== cursor.instanceId) {
          const resynced = await hostPort.request('events', { cursor: { kind: 'resync' } })
          if (mountedRef.current && resynced.kind === 'resync') {
            applyResyncSnapshot(resynced.snapshot)
            await fetchActiveRoomPage(activeRoomIdRef.current)
          }
        } else {
          cursorRef.current = { seq: page.nextSeq, instanceId: page.instanceId }
          if (page.events.length > 0) {
            setLastEvents(page.events)
            if (page.events.some(ev => ev.type === 'memory/engine-updated')) {
              setMemoryEngineEpoch(epoch => epoch + 1)
            }
            const [resynced, models] = await Promise.all([
              hostPort.request('events', { cursor: { kind: 'resync' } }),
              page.events.some(ev => ev.type === 'models/updated') ? hostPort.request('catalog', {}) : Promise.resolve(undefined),
            ])
            if (mountedRef.current && resynced.kind === 'resync') {
              applyResyncSnapshot(resynced.snapshot, models)
              await fetchActiveRoomPage(activeRoomIdRef.current)
            }
          }
        }
      } catch {
        // Keep last authoritative snapshot quietly on transient poll errors.
      } finally {
        inflightPollRef.current = false
        scheduleNext()
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') scheduleNext()
      else clearTimer()
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    scheduleNext()
    return () => {
      clearTimer()
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [hostPort, hasSnapshot, hasNonFinal, applyResyncSnapshot, fetchActiveRoomPage])

  const roomMessagesByRoom = useMemo(
    () => mergeRoomMessages(snapshot?.roomMessages ?? EMPTY_ROOM_MESSAGES, roomPages),
    [snapshot?.roomMessages, roomPages],
  )
  const mergedDeliveries = useMemo(
    () => mergeRoomDeliveries(snapshot?.roomDeliveries ?? EMPTY_ROOM_DELIVERIES, roomPages),
    [snapshot?.roomDeliveries, roomPages],
  )

  const settings = snapshot?.settings ?? EMPTY_SETTINGS
  const activeRoomMessages = activeRoomId ? (roomMessagesByRoom[activeRoomId] ?? EMPTY_ROOM_MESSAGES) : EMPTY_ROOM_MESSAGES
  const activeRoomDeliveries = activeRoomId ? (mergedDeliveries.byRoom[activeRoomId] ?? EMPTY_ROOM_DELIVERIES) : mergedDeliveries.all

  return {
    snapshot,
    loading,
    loadError,
    instanceId: snapshot?.instanceId ?? null,
    lastSeq: snapshot?.nextSeq ?? 0,
    lastEvents,
    bots: snapshot?.bots ?? EMPTY_BOTS,
    rooms: snapshot?.rooms ?? EMPTY_ROOMS,
    roomMembers: snapshot?.roomMembers ?? EMPTY_ROOM_MEMBERS,
    bindings: snapshot?.bindings ?? EMPTY_BINDINGS,
    alerts: snapshot?.alerts ?? EMPTY_ALERTS,
    latestPreviews: snapshot?.latestPreviews ?? EMPTY_PREVIEWS,
    workItems: snapshot?.workItems ?? EMPTY_WORK_ITEMS,
    attempts: snapshot?.attempts ?? EMPTY_ATTEMPTS,
    actionRequired: snapshot?.actionRequired ?? EMPTY_ACTIONS,
    deliveries: snapshot?.deliveries ?? EMPTY_DELIVERIES,
    roomDeliveries: activeRoomDeliveries,
    roomMessages: activeRoomMessages,
    roomMessagesByRoom,
    roomDeliveriesByRoom: mergedDeliveries.byRoom,
    catalog,
    settings,
    primaryBotId: settings.primaryBotId,
    memoryEngineEpoch,
    refreshHost,
  }
}
