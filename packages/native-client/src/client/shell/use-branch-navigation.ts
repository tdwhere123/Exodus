import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { BotRecord, RoomMember, RoomRecord, SessionBinding, WorkItem } from '@exodus/protocol'
import {
  captureOriginSnapshot,
  computeRestoredScrollTop,
  formatForkSessionLabel,
  prependWorkerSupplementDraft,
  resolveWorkerSupplementTarget,
  validateOriginAvailability,
  type BranchOriginSnapshot,
} from './branch-origin.ts'
import type { ActiveBranchView } from './branch-view-types.ts'
import type { PersistedRouteState } from './route-state.ts'

export interface CenterScrollAnchor {
  readonly scrollTop: number
  readonly anchorTurnId: string | null
  readonly anchorOffset: number
}

function readTransformY(el: HTMLElement): number {
  if (typeof window === 'undefined' || typeof DOMMatrixReadOnly === 'undefined') return 0
  const transform = window.getComputedStyle(el).transform
  if (!transform || transform === 'none') return 0
  try {
    const y = new DOMMatrixReadOnly(transform).m42
    return Number.isFinite(y) ? y : 0
  } catch {
    return 0
  }
}

function readCumulativeTransformY(el: HTMLElement, stopAt: HTMLElement): number {
  let total = 0
  let cur: HTMLElement | null = el
  while (cur && cur !== stopAt) {
    total += readTransformY(cur)
    cur = cur.parentElement
  }
  return total
}

export function readFirstVisibleTurnAnchor(scroller: HTMLElement, lane: HTMLElement): CenterScrollAnchor {
  const scrollerTop = scroller.getBoundingClientRect().top
  const turns = Array.from(lane.querySelectorAll<HTMLElement>('[data-turn-id]'))
  for (const el of turns) {
    const rect = el.getBoundingClientRect()
    const shiftY = readCumulativeTransformY(el, scroller)
    if (rect.bottom - shiftY >= scrollerTop) {
      return {
        scrollTop: scroller.scrollTop,
        anchorTurnId: el.dataset.turnId ?? null,
        anchorOffset: rect.top - shiftY - scrollerTop,
      }
    }
  }
  return { scrollTop: scroller.scrollTop, anchorTurnId: null, anchorOffset: 0 }
}

/**
 * Restores a conversation's scrollTop with sub-pixel precision across entry animations
 * (ignoring .ex-route-enter and .ex-stream-entry translateY) and next-frame height settling,
 * stopping once the user interacts.
 */
export function applyRestoredScroll(
  scroller: HTMLElement,
  lane: HTMLElement,
  restore: BranchOriginSnapshot,
  onSynced: () => void,
): () => void {
  const applyOnce = () => {
    const anchorEl = restore.anchorTurnId
      ? lane.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(restore.anchorTurnId)}"]`)
      : null
    const shiftY = anchorEl ? readCumulativeTransformY(anchorEl, scroller) : 0
    const nextTop = computeRestoredScrollTop({
      currentScrollTop: scroller.scrollTop,
      anchorViewportTop: anchorEl ? anchorEl.getBoundingClientRect().top - shiftY : null,
      containerViewportTop: scroller.getBoundingClientRect().top,
      savedAnchorOffset: restore.anchorOffset,
      fallbackScrollTop: restore.scrollTop,
    })
    const prevBehavior = scroller.style.scrollBehavior
    scroller.style.scrollBehavior = 'auto'
    scroller.scrollTop = nextTop
    scroller.style.scrollBehavior = prevBehavior
    onSynced()
  }

  applyOnce()
  if (typeof window === 'undefined') return () => {}

  let userInteracted = false
  const stopOnUserInput = () => { userInteracted = true }
  scroller.addEventListener('wheel', stopOnUserInput, { passive: true, once: true })
  scroller.addEventListener('touchstart', stopOnUserInput, { passive: true, once: true })
  scroller.addEventListener('pointerdown', stopOnUserInput, { passive: true, once: true })

  let raf2 = 0
  const raf1 = window.requestAnimationFrame(() => {
    if (!userInteracted) applyOnce()
    raf2 = window.requestAnimationFrame(() => {
      if (!userInteracted) applyOnce()
    })
  })

  return () => {
    window.cancelAnimationFrame(raf1)
    window.cancelAnimationFrame(raf2)
    scroller.removeEventListener('wheel', stopOnUserInput)
    scroller.removeEventListener('touchstart', stopOnUserInput)
    scroller.removeEventListener('pointerdown', stopOnUserInput)
  }
}

interface CenterScrollBridge {
  readonly scopeKey: string
  readonly readAnchor: () => CenterScrollAnchor
}

let activeScrollBridge: CenterScrollBridge | null = null
let pendingScrollRestore: BranchOriginSnapshot | null = null

export function registerCenterScrollBridge(bridge: CenterScrollBridge): () => void {
  activeScrollBridge = bridge
  return () => {
    if (activeScrollBridge === bridge) activeScrollBridge = null
  }
}

export function readCenterMessageAnchor(routeKind: 'bot' | 'room', targetId: string): string | null {
  const routeKey = routeKind === 'bot' ? `bot:${targetId}:` : `room:${targetId}`
  if (activeScrollBridge?.scopeKey !== routeKey) return null
  const turnId = activeScrollBridge.readAnchor().anchorTurnId
  const prefix = routeKind === 'bot' ? 'chat:' : 'room:'
  return turnId?.startsWith(prefix) ? turnId.slice(prefix.length) : null
}

export function consumePendingScrollRestore(routeKind: 'bot' | 'room', targetId: string): BranchOriginSnapshot | null {
  if (
    pendingScrollRestore
    && pendingScrollRestore.routeKind === routeKind
    && pendingScrollRestore.targetId === targetId
  ) {
    const snap = pendingScrollRestore
    pendingScrollRestore = null
    return snap
  }
  return null
}

export function peekPendingScrollRestore(routeKind: 'bot' | 'room', targetId: string): boolean {
  return Boolean(
    pendingScrollRestore
    && pendingScrollRestore.routeKind === routeKind
    && pendingScrollRestore.targetId === targetId,
  )
}

export interface UseBranchNavigationOptions {
  readonly routeState: PersistedRouteState
  readonly setRouteState: Dispatch<SetStateAction<PersistedRouteState>>
  readonly bots: readonly BotRecord[]
  readonly rooms: readonly RoomRecord[]
  readonly roomMembers: readonly RoomMember[]
  readonly bindings: readonly SessionBinding[]
  readonly workItems: readonly WorkItem[]
  readonly draftKey: string
}

export interface UseBranchNavigationResult {
  readonly activeBranchView: ActiveBranchView
  readonly selectBranchView: (view: ActiveBranchView) => void
  readonly returnToOrigin: () => void
  readonly supplementWorker: (workItemId: string, title?: string) => void
  readonly originUnavailableNotice: string | null
}

export function useBranchNavigation({
  routeState,
  setRouteState,
  bots,
  rooms,
  bindings,
  workItems,
  draftKey,
}: UseBranchNavigationOptions): UseBranchNavigationResult {
  const [activeBranchView, setActiveBranchView] = useState<ActiveBranchView>({ kind: 'main' })
  const [originUnavailableNotice, setOriginUnavailableNotice] = useState<string | null>(null)

  const originSnapshotRef = useRef<BranchOriginSnapshot | null>(null)
  const activeBranchRef = useRef<ActiveBranchView>(activeBranchView)
  activeBranchRef.current = activeBranchView
  const pendingBranchAfterRouteRef = useRef<ActiveBranchView | null>(null)

  useEffect(() => {
    if (pendingBranchAfterRouteRef.current) {
      const next = pendingBranchAfterRouteRef.current
      pendingBranchAfterRouteRef.current = null
      setActiveBranchView(next)
      setOriginUnavailableNotice(null)
      return
    }
    setActiveBranchView({ kind: 'main' })
    setOriginUnavailableNotice(null)
  }, [routeState.routeKind, routeState.targetId])

  const selectBranchView = useCallback((view: ActiveBranchView) => {
    setOriginUnavailableNotice(null)
    if (activeBranchRef.current.kind === 'main' && view.kind !== 'main') {
      const anchor = activeScrollBridge?.readAnchor() ?? {
        scrollTop: 0,
        anchorTurnId: null,
        anchorOffset: 0,
      }
      originSnapshotRef.current = captureOriginSnapshot({
        routeState,
        draftKey,
        scrollTop: anchor.scrollTop,
        anchorTurnId: anchor.anchorTurnId,
        anchorOffset: anchor.anchorOffset,
      })
    }
    setActiveBranchView(view)
  }, [routeState, draftKey])

  const returnToOrigin = useCallback(() => {
    const snapshot = originSnapshotRef.current
    if (!snapshot) {
      setOriginUnavailableNotice(null)
      setActiveBranchView({ kind: 'main' })
      return
    }

    const check = validateOriginAvailability(snapshot, { bots, rooms })
    if (!check.available) {
      // Stay in place and preserve work controls when origin was archived or deleted.
      setOriginUnavailableNotice(check.reason)
      return
    }

    setOriginUnavailableNotice(null)
    pendingScrollRestore = snapshot
    originSnapshotRef.current = null

    const routeChanging = routeState.routeKind !== snapshot.routeKind || routeState.targetId !== snapshot.targetId
    setRouteState(prev => ({
      ...prev,
      routeKind: snapshot.routeKind,
      targetId: snapshot.targetId,
      rightPanelOpen: snapshot.rightPanel.open,
      rightPanelTab: snapshot.rightPanel.tab,
      rightPanelWidth: snapshot.rightPanel.width,
      sessionCardOpen: snapshot.sessionCardOpen,
    }))
    if (!routeChanging) {
      setActiveBranchView({ kind: 'main' })
    }
  }, [bots, rooms, routeState.routeKind, routeState.targetId, setRouteState])

  const supplementWorker = useCallback((workItemId: string, title?: string) => {
    const item = workItems.find(entry => entry.workItemId === workItemId)
    const resolvedTitle = title ?? item?.title ?? workItemId
    const target = resolveWorkerSupplementTarget({
      workItemId,
      workItems,
      bindings,
      bots,
      rooms,
    })

    if (target.kind === 'unavailable') {
      setOriginUnavailableNotice(target.reason)
      return
    }

    setOriginUnavailableNotice(null)
    originSnapshotRef.current = null

    if (target.kind === 'room') {
      const routeChanging = routeState.routeKind !== 'room' || routeState.targetId !== target.roomId
      setRouteState(prev => ({
        ...prev,
        routeKind: 'room',
        targetId: target.roomId,
        drafts: {
          ...prev.drafts,
          [target.draftKey]: prependWorkerSupplementDraft(
            prev.drafts[target.draftKey] ?? '',
            workItemId,
            resolvedTitle,
          ),
        },
      }))
      if (!routeChanging) setActiveBranchView({ kind: 'main' })
      return
    }

    if (target.kind === 'bot') {
      const routeChanging = routeState.routeKind !== 'bot' || routeState.targetId !== target.botId
      setRouteState(prev => ({
        ...prev,
        routeKind: 'bot',
        targetId: target.botId,
        drafts: {
          ...prev.drafts,
          [target.draftKey]: prependWorkerSupplementDraft(
            prev.drafts[target.draftKey] ?? '',
            workItemId,
            resolvedTitle,
          ),
        },
      }))
      if (!routeChanging) setActiveBranchView({ kind: 'main' })
      return
    }

    const forkView: Extract<ActiveBranchView, { kind: 'fork' }> = {
      kind: 'fork',
      branchId: target.bindingId,
      title: resolvedTitle,
      sessionLabel: formatForkSessionLabel({
        cutPointRef: target.cutPointRef,
        branchId: target.bindingId,
      }),
      parentBindingId: target.parentBindingId,
      cutPointTitle: target.cutPointRef ?? '分支切点',
      cutPointTurnId: target.cutPointRef ?? null,
      ownerBotId: target.ownerBotId,
      messages: [],
    }
    const nextRouteKind = target.roomId ? 'room' : 'bot'
    const nextTargetId = target.roomId ?? target.ownerBotId
    const routeChanging = routeState.routeKind !== nextRouteKind || routeState.targetId !== nextTargetId

    if (routeChanging) pendingBranchAfterRouteRef.current = forkView
    setRouteState(prev => ({
      ...prev,
      routeKind: nextRouteKind,
      targetId: nextTargetId,
      drafts: {
        ...prev.drafts,
        [target.draftKey]: prependWorkerSupplementDraft(
          prev.drafts[target.draftKey] ?? '',
          workItemId,
          resolvedTitle,
        ),
      },
    }))
    if (!routeChanging) setActiveBranchView(forkView)
  }, [workItems, bindings, bots, rooms, routeState.routeKind, routeState.targetId, setRouteState])

  return {
    activeBranchView,
    selectBranchView,
    returnToOrigin,
    supplementWorker,
    originUnavailableNotice,
  }
}
