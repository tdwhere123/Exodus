import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'

export const STREAM_PIN_THRESHOLD_PX = 24

export type StreamFollowState = 'pinned' | 'detached'

export interface UseStreamFollowOptions {
  readonly scrollRef: RefObject<HTMLDivElement | null>
  readonly contentRef: RefObject<HTMLDivElement | null>
  readonly scopeKey: string
  readonly itemCount: number
  readonly growthToken: string | number
  readonly skipInitialBottom?: boolean | undefined
}

export interface UseStreamFollowResult {
  readonly followState: StreamFollowState
  readonly unseenCount: number
  readonly jumpToLatest: () => void
  readonly syncFollowState: () => void
}

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

function isNearBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= STREAM_PIN_THRESHOLD_PX
}

function hasExpandedSelectionInside(container: HTMLElement | null): boolean {
  if (!container || typeof window === 'undefined' || !window.getSelection) return false
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed) return false
  const anchor = sel.anchorNode
  const focus = sel.focusNode
  return Boolean((anchor && container.contains(anchor)) || (focus && container.contains(focus)))
}

export function useStreamFollow({
  scrollRef,
  contentRef,
  scopeKey,
  itemCount,
  growthToken,
  skipInitialBottom = false,
}: UseStreamFollowOptions): UseStreamFollowResult {
  const [followState, setFollowState] = useState<StreamFollowState>('pinned')
  const [unseenCount, setUnseenCount] = useState(0)

  const followStateRef = useRef<StreamFollowState>('pinned')
  const composingRef = useRef(false)
  const prevScopeRef = useRef<string | null>(null)
  const prevItemCountRef = useRef(itemCount)
  const prevGrowthRef = useRef(growthToken)

  const syncFollowState = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const next: StreamFollowState = isNearBottom(el) ? 'pinned' : 'detached'
    followStateRef.current = next
    setFollowState(prev => (prev === next ? prev : next))
    if (next === 'pinned') {
      setUnseenCount(prev => (prev === 0 ? prev : 0))
    }
  }, [scrollRef])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onCompStart = () => { composingRef.current = true }
    const onCompEnd = () => { composingRef.current = false }
    document.addEventListener('compositionstart', onCompStart, true)
    document.addEventListener('compositionend', onCompEnd, true)
    return () => {
      document.removeEventListener('compositionstart', onCompStart, true)
      document.removeEventListener('compositionend', onCompEnd, true)
    }
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onScroll = () => syncFollowState()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [scrollRef, scopeKey, syncFollowState])

  // On first entry to a scope, land at the bottom unless an origin snapshot or focusTurnId is restoring scroll.
  useIsomorphicLayoutEffect(() => {
    if (prevScopeRef.current === scopeKey) return
    prevScopeRef.current = scopeKey
    prevItemCountRef.current = itemCount
    prevGrowthRef.current = growthToken
    setUnseenCount(0)

    const el = scrollRef.current
    if (!el) return
    if (skipInitialBottom) {
      syncFollowState()
      return
    }
    el.scrollTop = el.scrollHeight
    followStateRef.current = 'pinned'
    setFollowState('pinned')
  }, [scopeKey, skipInitialBottom, scrollRef, itemCount, growthToken, syncFollowState])

  // On message/stream growth, auto-scroll ONLY when pinned + selection collapsed + not composing IME.
  useIsomorphicLayoutEffect(() => {
    if (prevScopeRef.current !== scopeKey) return
    const deltaItems = Math.max(0, itemCount - prevItemCountRef.current)
    const grew = growthToken !== prevGrowthRef.current || deltaItems > 0
    prevItemCountRef.current = itemCount
    prevGrowthRef.current = growthToken
    if (!grew) return

    const el = scrollRef.current
    if (!el) return

    const canAutoScroll =
      followStateRef.current === 'pinned'
      && !hasExpandedSelectionInside(contentRef.current)
      && !composingRef.current

    if (canAutoScroll) {
      el.scrollTop = el.scrollHeight
      return
    }

    if (deltaItems > 0) {
      setUnseenCount(prev => prev + deltaItems)
    }
    syncFollowState()
  }, [scopeKey, itemCount, growthToken, scrollRef, contentRef, syncFollowState])

  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    followStateRef.current = 'pinned'
    setFollowState('pinned')
    setUnseenCount(0)
  }, [scrollRef])

  return {
    followState,
    unseenCount,
    jumpToLatest,
    syncFollowState,
  }
}
