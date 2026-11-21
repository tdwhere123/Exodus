import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'

export interface SlidingIndicatorRect {
  readonly x: number
  readonly width: number
  readonly ready: boolean
}

/**
 * Measures the active item inside a horizontal tablist / segmented control and
 * returns translateX + width coordinates for a shared sliding pill indicator.
 */
export function useSlidingIndicator<K extends string>(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: K | null,
) {
  const itemRefs = useRef<Partial<Record<K, HTMLElement | null>>>({})
  const [rect, setRect] = useState<SlidingIndicatorRect>({ x: 0, width: 0, ready: false })

  const registerItem = useCallback((key: K) => (el: HTMLElement | null) => {
    itemRefs.current[key] = el
  }, [])

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container || activeKey === null) {
      setRect(prev => (prev.ready ? { x: prev.x, width: 0, ready: false } : prev))
      return
    }

    const measure = () => {
      const target = itemRefs.current[activeKey]
      if (!target || !container) {
        setRect(prev => (prev.ready ? { ...prev, ready: false } : prev))
        return
      }
      const containerRect = container.getBoundingClientRect()
      const targetRect = target.getBoundingClientRect()
      if (targetRect.width <= 0) return
      const nextX = Math.round(targetRect.left - containerRect.left + container.scrollLeft)
      const nextW = Math.round(targetRect.width)
      setRect(prev => (
        prev.ready && prev.x === nextX && prev.width === nextW
          ? prev
          : { x: nextX, width: nextW, ready: true }
      ))
    }

    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    const activeEl = itemRefs.current[activeKey]
    if (activeEl) observer.observe(activeEl)
    return () => observer.disconnect()
  }, [containerRef, activeKey])

  return { rect, registerItem }
}
