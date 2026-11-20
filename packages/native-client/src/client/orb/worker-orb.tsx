import { useMemo, type CSSProperties } from 'react'
import type { AvatarSpec } from '@exodus/protocol'
import { resolveAvatarSpec } from './orb-palette.ts'

export type WorkerOrbProps = {
  readonly callerAvatarSpec?: AvatarSpec
  readonly running?: boolean
  readonly size?: number
  readonly label?: string
  readonly decorative?: boolean
}

export function WorkerOrb({
  callerAvatarSpec,
  running = false,
  size = 22,
  label = '临时 Worker',
  decorative = false,
}: WorkerOrbProps) {
  const avatar = useMemo(() => resolveAvatarSpec(callerAvatarSpec), [callerAvatarSpec])
  const sky = avatar.kind === 'orb' ? avatar.spec.skyMid : 'var(--ex-accent)'
  const horizon = avatar.kind === 'orb' ? avatar.spec.skyHorizon : 'var(--ex-accent-soft)'

  const style = {
    '--ex-worker-size': `${size}px`,
    '--ex-worker-sky': sky,
    '--ex-worker-soft': horizon,
  } as CSSProperties

  return (
    <span
      className="ex-worker-orb"
      style={style}
      data-running={running ? 'true' : 'false'}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative ? 'true' : undefined}
    >
      <span className="ex-worker-orb__fill" aria-hidden="true" />
      <svg
        className="ex-worker-orb__ring"
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
      >
        <circle
          cx="12"
          cy="12"
          r="10.5"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeDasharray="2 2"
        />
      </svg>
    </span>
  )
}
