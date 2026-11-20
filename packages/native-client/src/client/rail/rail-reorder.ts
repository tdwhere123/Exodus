import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

/**
 * Maintains stable row order while pointer hover or keyboard focus is active inside
 * the list, and animates deferred reorders with WAAPI FLIP 300ms after leave.
 */
export function useFrozenFlipOrder<T extends { readonly key: string }>(
  desiredItems: readonly T[],
) {
  const [renderedKeys, setRenderedKeys] = useState<readonly string[]>(() =>
    desiredItems.map(item => item.key),
  )
  const [isFrozen, setIsFrozen] = useState(false)
  const frozenRef = useRef(false)
  const pendingRef = useRef<readonly string[] | null>(null)
  const leaveTimerRef = useRef<number | null>(null)
  const prevRectsRef = useRef<Map<string, DOMRect>>(new Map())
  const nodeMapRef = useRef<Map<string, HTMLElement>>(new Map())

  const captureRects = useCallback(() => {
    const rects = new Map<string, DOMRect>()
    for (const [key, node] of nodeMapRef.current.entries()) {
      rects.set(key, node.getBoundingClientRect())
    }
    prevRectsRef.current = rects
  }, [])

  const applyOrder = useCallback((nextKeys: readonly string[]) => {
    captureRects()
    setRenderedKeys(nextKeys)
  }, [captureRects])

  useEffect(() => {
    const nextKeys = desiredItems.map(item => item.key)
    const sameOrder =
      nextKeys.length === renderedKeys.length
      && nextKeys.every((key, i) => key === renderedKeys[i])
    if (sameOrder) {
      pendingRef.current = null
      return
    }
    if (frozenRef.current) {
      pendingRef.current = nextKeys
      return
    }
    applyOrder(nextKeys)
  }, [desiredItems, renderedKeys, applyOrder])

  useLayoutEffect(() => {
    const prevRects = prevRectsRef.current
    if (prevRects.size === 0) return
    prevRectsRef.current = new Map()
    const reduced = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

    for (const [key, node] of nodeMapRef.current.entries()) {
      const prev = prevRects.get(key)
      if (!prev) continue
      const next = node.getBoundingClientRect()
      const dy = prev.top - next.top
      if (Math.abs(dy) < 1) continue
      if (reduced || typeof node.animate !== 'function') continue
      node.animate(
        [
          { transform: `translateY(${dy}px)` },
          { transform: 'translateY(0)' },
        ],
        { duration: 240, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      )
    }
  }, [renderedKeys])

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current)
    }
  }, [])

  const registerRowRef = useCallback((key: string) => (el: HTMLElement | null) => {
    if (el) nodeMapRef.current.set(key, el)
    else nodeMapRef.current.delete(key)
  }, [])

  const onInteractionEnter = useCallback(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current)
      leaveTimerRef.current = null
    }
    if (!frozenRef.current) {
      frozenRef.current = true
      setIsFrozen(true)
    }
  }, [])

  const onInteractionLeave = useCallback(() => {
    if (leaveTimerRef.current !== null) window.clearTimeout(leaveTimerRef.current)
    leaveTimerRef.current = window.setTimeout(() => {
      leaveTimerRef.current = null
      frozenRef.current = false
      setIsFrozen(false)
      const pending = pendingRef.current
      if (pending) {
        pendingRef.current = null
        applyOrder(pending)
      }
    }, 300)
  }, [applyOrder])

  const itemByKey = new Map(desiredItems.map(item => [item.key, item]))
  const orderedItems: T[] = []
  for (const key of renderedKeys) {
    const item = itemByKey.get(key)
    if (item) orderedItems.push(item)
  }
  for (const item of desiredItems) {
    if (!renderedKeys.includes(item.key)) orderedItems.push(item)
  }

  return {
    orderedItems,
    isFrozen,
    registerRowRef,
    onInteractionEnter,
    onInteractionLeave,
  }
}
