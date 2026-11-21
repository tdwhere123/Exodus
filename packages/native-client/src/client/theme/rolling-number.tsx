import { useEffect, useRef, useState } from 'react'
import { formatRollingValue } from '../shell/motion-math.ts'

export { formatRollingValue }

export interface RollingNumberProps {
  readonly value: number
  readonly maxDisplay?: number | undefined
  readonly className?: string | undefined
  readonly ariaLabel?: string | undefined
}

/**
 * Lightweight tabular rolling counter.
 * Keeps only the current text inside the DOM text node so screen readers and
 * text assertions read the exact value, while outgoing digits animate through
 * a `data-prev-digit` pseudo-element when the count changes.
 */
export function RollingNumber({
  value,
  maxDisplay,
  className,
  ariaLabel,
}: RollingNumberProps) {
  const formatted = formatRollingValue(value, maxDisplay)
  const prevValueRef = useRef(value)
  const prevFormattedRef = useRef(formatted)
  const [motion, setMotion] = useState<{
    readonly dir: 'idle' | 'up' | 'down'
    readonly prevFormatted: string
    readonly seq: number
  }>({
    dir: 'idle',
    prevFormatted: formatted,
    seq: 0,
  })

  useEffect(() => {
    const prevVal = prevValueRef.current
    const prevStr = prevFormattedRef.current
    if (prevVal === value && prevStr === formatted) return
    prevValueRef.current = value
    prevFormattedRef.current = formatted
    setMotion(current => ({
      dir: value > prevVal ? 'up' : value < prevVal ? 'down' : 'idle',
      prevFormatted: prevStr,
      seq: current.seq + 1,
    }))
  }, [value, formatted])

  const chars = [...formatted]
  const prevChars = [...motion.prevFormatted]
  const rootClass = className ? `ex-rolling-num ex-tabular ${className}` : 'ex-rolling-num ex-tabular'

  return (
    <span
      className={rootClass}
      data-rolling-number="true"
      data-roll-dir={motion.dir}
      aria-label={ariaLabel}
      aria-live={ariaLabel ? 'polite' : undefined}
    >
      {chars.map((char, idx) => {
        const rightOffset = chars.length - 1 - idx
        const prevChar = prevChars[prevChars.length - 1 - rightOffset]
        const changed = motion.dir !== 'idle' && prevChar !== undefined && prevChar !== char
        return (
          <span
            key={`${rightOffset}:${changed ? motion.seq : 0}`}
            className="ex-rolling-num__slot"
            data-rolling={changed ? motion.dir : 'idle'}
            data-prev-digit={changed ? prevChar : undefined}
          >
            <span className="ex-rolling-num__digit">{char}</span>
          </span>
        )
      })}
    </span>
  )
}
