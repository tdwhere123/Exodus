import type { CSSProperties } from 'react'
import type { AvatarSpec, BotLifecycleState, ModelReadiness } from '@exodus/protocol'
import { BotOrb } from './bot-orb.tsx'
import type { OrbActivityState, OrbAttentionState } from './orb-appearance.ts'

export type ClusterMember = {
  readonly botId: string
  readonly name: string
  readonly avatarSpec?: AvatarSpec | undefined
  readonly lifecycle?: BotLifecycleState | undefined
  readonly readiness?: ModelReadiness | undefined
  readonly activity?: OrbActivityState | undefined
  readonly attention?: OrbAttentionState | undefined
}

export type RoomOrbClusterProps = {
  readonly coordinator: ClusterMember | null
  readonly members: readonly ClusterMember[]
  readonly size?: number
  readonly roomName?: string
  readonly compact?: boolean
}

export function RoomOrbCluster({
  coordinator,
  members,
  size = 24,
  roomName = 'Room',
  compact = false,
}: RoomOrbClusterProps) {
  const ordered = coordinator
    ? [coordinator, ...members.filter(m => m.botId !== coordinator.botId)]
    : [...members]

  const primary = ordered[0]
  const secondary = compact ? ordered.slice(1, 2) : ordered.slice(1, 3)
  const overflowCount = compact ? Math.max(0, ordered.length - 2) : Math.max(0, ordered.length - 3)
  /* 0.6875 maps 32px -> 22px, 48px -> 33px, 56px -> 38px cleanly. */
  const secondarySize = Math.max(14, Math.round(size * (compact ? 0.6875 : 0.72)))

  const style = {
    '--ex-cluster-size': `${size}px`,
  } as CSSProperties

  return (
    <span
      className={compact ? 'ex-room-cluster ex-room-cluster--compact' : 'ex-room-cluster'}
      style={style}
      role="img"
      aria-label={`${roomName}（${ordered.length} 位成员）`}
    >
      {primary && (
        <span className="ex-room-cluster__front">
          <BotOrb
            botId={primary.botId}
            name={primary.name}
            avatarSpec={primary.avatarSpec}
            lifecycle={primary.lifecycle}
            readiness={primary.readiness}
            activity={primary.activity}
            attention={primary.attention}
            size={size}
          />
        </span>
      )}
      {secondary.length > 0 && (
        <span className="ex-room-cluster__back">
          {secondary.map(member => (
            <span key={member.botId} className="ex-room-cluster__secondary">
              <BotOrb
                botId={member.botId}
                name={member.name}
                avatarSpec={member.avatarSpec}
                lifecycle={member.lifecycle}
                readiness={member.readiness}
                activity={member.activity}
                attention={member.attention}
                size={secondarySize}
              />
            </span>
          ))}
        </span>
      )}
      {overflowCount > 0 && (
        <span className="ex-room-cluster__overflow" data-cluster-overflow={overflowCount}>
          +{overflowCount}
        </span>
      )}
    </span>
  )
}
