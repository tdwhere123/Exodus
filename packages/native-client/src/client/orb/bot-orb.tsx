import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react'
import type { AvatarSpec, BotLifecycleState, ModelReadiness } from '@exodus/protocol'
import { registerWeatherOrb } from './orb-ambient.ts'
import { projectOrbAppearance, type OrbActivityState, type OrbAttentionState } from './orb-appearance.ts'
import { resolveAvatarSpec } from './orb-palette.ts'
import { deriveOrbSeed } from './orb-seed.ts'

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect

export type BotOrbProps = {
  readonly botId: string
  readonly name: string
  readonly avatarSpec?: AvatarSpec | undefined
  readonly lifecycle?: BotLifecycleState | undefined
  readonly readiness?: ModelReadiness | undefined
  readonly activity?: OrbActivityState | undefined
  readonly attention?: OrbAttentionState | undefined
  readonly size?: number | undefined
  readonly className?: string | undefined
  readonly staticPreview?: boolean | undefined
  readonly decorative?: boolean | undefined
  readonly hidePip?: boolean | undefined
}

export function BotOrb({
  botId,
  name,
  avatarSpec,
  lifecycle = 'active',
  readiness = 'ready',
  activity = 'idle',
  attention = 'none',
  size = 40,
  className = '',
  staticPreview = false,
  decorative = false,
  hidePip = false,
}: BotOrbProps) {
  const orbRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const avatar = useMemo(() => resolveAvatarSpec(avatarSpec), [avatarSpec])
  const seed = useMemo(() => deriveOrbSeed(botId), [botId])
  const appearance = useMemo(
    () => projectOrbAppearance({ lifecycle, readiness, activity, attention }),
    [lifecycle, readiness, activity, attention],
  )

  const isPhoto = avatar.kind === 'photo' && !appearance.stripHue
  const isPaintOrb = avatar.kind === 'orb' && !appearance.stripHue
  const effectiveTempo = staticPreview ? 'paused' : appearance.motionTempo
  const showPip = !hidePip && size >= 28 && appearance.pip !== 'none'

  useIsomorphicLayoutEffect(() => {
    const el = orbRef.current
    const canvas = canvasRef.current
    if (!el || !canvas || !isPaintOrb || avatar.kind !== 'orb') return
    return registerWeatherOrb({
      element: el,
      canvas,
      size,
      spec: avatar.spec,
      seed,
      mood: appearance.weatherMood,
      tempo: effectiveTempo,
      staticPreview,
    })
  }, [isPaintOrb, avatar, size, seed, appearance.weatherMood, effectiveTempo, staticPreview])

  const wrapStyle = {
    '--ex-orb-size': `${size}px`,
  } as CSSProperties

  const orbStyle = useMemo(() => {
    if (!isPaintOrb || avatar.kind !== 'orb') return undefined
    return {
      '--ex-orb-sky-top': avatar.spec.skyTop,
      '--ex-orb-sky-mid': avatar.spec.skyMid,
      '--ex-orb-sky-horizon': avatar.spec.skyHorizon,
      '--ex-orb-mist-tint': avatar.spec.mistTint,
    } as CSSProperties
  }, [isPaintOrb, avatar])

  const photoStyle = useMemo<CSSProperties | undefined>(() => {
    if (!isPhoto || avatar.kind !== 'photo') return undefined
    const crop = avatar.crop
    if (!crop) return undefined
    return {
      transform: `translate(${crop.x}%, ${crop.y}%) scale(${crop.scale})`,
    }
  }, [isPhoto, avatar])

  const ariaLabel = appearance.visualState === 'deleted_tombstone'
    ? '已删除成员'
    : `${name}（${appearance.stateLabel}）`

  return (
    <span
      className={`ex-orb-wrap ${className}`.trim()}
      style={wrapStyle}
      data-orb-size={size}
      data-photo={isPhoto ? 'true' : 'false'}
      data-visual-state={appearance.visualState}
      data-weather-mood={appearance.weatherMood}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : ariaLabel}
      aria-hidden={decorative ? 'true' : undefined}
    >
      <div
        ref={orbRef}
        className={[
          'ex-orb',
          isPhoto ? 'ex-orb--photo' : appearance.stripHue ? 'ex-orb--tombstone' : 'ex-orb--paint',
        ].filter(Boolean).join(' ')}
        style={orbStyle}
        data-tempo={effectiveTempo}
        data-visual-state={appearance.visualState}
        data-weather-mood={appearance.weatherMood}
        data-offscreen="false"
      >
        {isPhoto && avatar.kind === 'photo' ? (
          <img
            className="ex-orb__photo-img"
            src={avatar.resourceRef}
            alt={name}
            style={photoStyle}
            draggable={false}
          />
        ) : isPaintOrb ? (
          <canvas
            ref={canvasRef}
            className="ex-orb__weather-canvas"
            width={size}
            height={size}
            aria-hidden="true"
          />
        ) : null}
        <div className="ex-orb__layer ex-orb__rim" aria-hidden="true" />
      </div>
      {showPip && (
        <span
          className={`ex-orb__pip ex-orb__pip--${appearance.pip}`}
          aria-hidden="true"
          data-orb-pip={appearance.pip}
        />
      )}
    </span>
  )
}
