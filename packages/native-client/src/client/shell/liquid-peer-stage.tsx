import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { WorkerOrb } from '../orb/worker-orb.tsx'
import type { ActiveBranchView, StageWorkerItem } from './branch-view-models.ts'
import { formatDurationLabel } from './center-stream-model.ts'
import { computePeerStageLayout, type PeerStageMetrics } from './liquid-peer-layout.ts'

/**
 * Locked-width vertical cross-dissolve between an identity's display name and
 * its "记忆" hint. Both spans occupy `grid-area: 1 / 1` so container width is
 * fixed to `max(width(name), width(alt))` and never shifts on hover or focus.
 */
export function NameMemoryMorph({
  name,
  alt = '记忆',
  className,
}: {
  readonly name: string
  readonly alt?: string | undefined
  readonly className?: string | undefined
}) {
  const rootClass = className ? `ex-name-morph ${className}` : 'ex-name-morph'
  return (
    <span className={rootClass} data-name-morph="true">
      <span className="ex-name-morph__primary">{name}</span>
      <span className="ex-name-morph__alt" aria-hidden="true">{alt}</span>
    </span>
  )
}

/*
 * Graduated-size peer-level liquid expansion shared by the Companion
 * IdentityStage and the Dots floating header. Two layers, as metaballs need:
 * an OPAQUE pigment layer under an SVG goo filter (blur + alpha threshold)
 * that fuses and stretches between orbs, and a crisp unfiltered layer above
 * it carrying the real BotOrb / WorkerOrb and micro-labels — antialiased text
 * or canvas would be eaten by the threshold.
 */

export interface LiquidPeerStageProps {
  readonly variant: 'companion' | 'floating'
  readonly metrics: PeerStageMetrics
  readonly primary: ReactNode
  readonly workers: readonly StageWorkerItem[]
  readonly expanded: boolean
  readonly activeBranchView: ActiveBranchView
  readonly hoveredWorkItemId?: string | null | undefined
  readonly onHoverWorkItem?: ((workItemId: string | null) => void) | undefined
  readonly onSelectWorker: (view: Extract<ActiveBranchView, { kind: 'worker' }>) => void
}

type PlacementStyle = CSSProperties & Record<`--ex-${string}`, string | number>

function placement(x: number, size: number, index = 0): PlacementStyle {
  return { '--ex-peer-x': `${x}px`, '--ex-peer-size': `${size}px`, '--ex-peer-idx': index }
}

export function LiquidPeerStage({
  variant, metrics, primary, workers, expanded, activeBranchView, hoveredWorkItemId, onHoverWorkItem, onSelectWorker,
}: LiquidPeerStageProps) {
  const rawId = useId()
  const gooId = `ex-peer-goo-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`
  const layout = useMemo(() => computePeerStageLayout(workers, metrics), [workers, metrics])
  const [detailId, setDetailId] = useState<string | null>(null)
  const seenWorkerIdsRef = useRef<Set<string> | null>(null)
  const [buddingIds, setBuddingIds] = useState<ReadonlySet<string>>(() => new Set())
  const isOpen = expanded && layout.peers.length > 0
  const detail = isOpen ? layout.peers.find(peer => peer.item.workItem.workItemId === (detailId ?? hoveredWorkItemId)) : undefined
  const primaryScale = isOpen ? metrics.primaryOpen / metrics.primaryRest : 1

  useEffect(() => {
    const currentIds = layout.peers.map(peer => peer.item.workItem.workItemId)
    if (seenWorkerIdsRef.current === null) {
      seenWorkerIdsRef.current = new Set(currentIds)
      return
    }
    const newlyAdded = currentIds.filter(id => !seenWorkerIdsRef.current!.has(id))
    seenWorkerIdsRef.current = new Set(currentIds)
    if (newlyAdded.length === 0) return
    setBuddingIds(new Set(newlyAdded))
    const timer = window.setTimeout(() => setBuddingIds(new Set()), 480)
    return () => window.clearTimeout(timer)
  }, [layout.peers])

  const focusPeer = (id: string | null) => {
    setDetailId(id)
    onHoverWorkItem?.(id)
  }

  return (
    <div
      className="ex-peer-stage"
      data-variant={variant}
      data-open={isOpen ? 'true' : 'false'}
      data-has-workers={layout.peers.length > 0 ? 'true' : 'false'}
      style={{
        '--ex-peer-primary-rest': `${metrics.primaryRest}px`,
        '--ex-peer-primary-open': `${metrics.primaryOpen}px`,
        '--ex-peer-label-w': `${metrics.labelWidth}px`,
        '--ex-peer-max-size': `${metrics.medium}px`,
      } as PlacementStyle}
    >
      {layout.peers.length > 0 && (
        <>
          <svg className="ex-peer-stage__defs" width="0" height="0" aria-hidden="true" focusable="false">
            <defs>
              <filter id={gooId} colorInterpolationFilters="sRGB">
                <feGaussianBlur in="SourceGraphic" stdDeviation="5" result="blur" />
                {/* alpha * 20 - 9: below ~0.45 vanishes, above ~0.5 is solid, so nearby blobs fuse. */}
                <feColorMatrix in="blur" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -9" />
              </filter>
            </defs>
          </svg>
          <div className="ex-peer-stage__pigment" style={{ filter: `url(#${gooId})` }} aria-hidden="true">
            <span className="ex-peer-stage__blob ex-peer-stage__blob--primary" style={placement(layout.primaryX, metrics.primaryOpen + 8)} />
            {layout.necks.map((neck, idx) => (
              <span
                key={`neck-${idx}`}
                className="ex-peer-stage__blob ex-peer-stage__blob--neck"
                style={{ ...placement(neck.x, neck.height, idx), '--ex-peer-w': `${neck.width}px` } as PlacementStyle}
              />
            ))}
            {layout.peers.map((peer, idx) => (
              <span
                key={peer.item.workItem.workItemId}
                className="ex-peer-stage__blob ex-peer-stage__blob--peer"
                style={placement(peer.x, peer.size + 8, idx)}
              />
            ))}
            {layout.overflow && (
              <span className="ex-peer-stage__blob ex-peer-stage__blob--peer" style={placement(layout.overflow.x, layout.overflow.size + 8, layout.peers.length)} />
            )}
          </div>
        </>
      )}

      <div
        className="ex-peer-stage__primary"
        style={{ ...placement(layout.primaryX, metrics.primaryRest), '--ex-peer-primary-scale': primaryScale } as PlacementStyle}
      >
        {primary}
      </div>

      {layout.peers.length > 0 && (
        <div className="ex-peer-stage__peers" role="group" aria-label="展开的子任务" aria-hidden={!isOpen} data-stage-worker-cluster="true">
          {layout.peers.map((peer, idx) => {
            const { workItem } = peer.item
            const selected = activeBranchView.kind === 'worker' && activeBranchView.workItemId === workItem.workItemId
            return (
              <button
                key={workItem.workItemId}
                type="button"
                className="ex-peer-orb"
                style={placement(peer.x, peer.size, idx)}
                tabIndex={isOpen ? 0 : -1}
                data-tier={peer.tier}
                data-tone={peer.item.statusTone}
                data-stage-worker={isOpen ? workItem.workItemId : undefined}
                data-selected={selected ? 'true' : 'false'}
                data-worker-bud={buddingIds.has(workItem.workItemId) ? 'true' : undefined}
                data-sync-hovered={hoveredWorkItemId === workItem.workItemId ? 'true' : 'false'}
                aria-label={`${workItem.title}（${peer.item.statusLabel}），进入子任务`}
                onPointerEnter={() => focusPeer(workItem.workItemId)}
                onPointerLeave={() => focusPeer(null)}
                onFocus={() => focusPeer(workItem.workItemId)}
                onBlur={() => focusPeer(null)}
                onClick={() => onSelectWorker(peer.item.targetView)}
              >
                <span className="ex-peer-orb__body" aria-hidden="true">
                  <WorkerOrb
                    {...(peer.item.callerBot ? { callerAvatarSpec: peer.item.callerBot.avatarSpec } : {})}
                    running={workItem.status === 'running'}
                    size={peer.size}
                    decorative
                  />
                  {(peer.item.statusTone === 'waiting' || peer.item.statusTone === 'failed') && (
                    <span className="ex-peer-orb__dot" data-tone={peer.item.statusTone} />
                  )}
                </span>
                <span className="ex-peer-orb__label" aria-hidden="true">{peer.item.shortName}</span>
              </button>
            )
          })}
          {layout.overflow && (
            <span
              className="ex-peer-orb ex-peer-orb--overflow ex-tabular"
              style={placement(layout.overflow.x, layout.overflow.size, layout.peers.length)}
              title={`另有 ${layout.overflow.count} 个子任务，见下方最近活动`}
            >
              <span className="ex-peer-orb__body">+{layout.overflow.count}</span>
            </span>
          )}
        </div>
      )}

      <div className="ex-peer-stage__detail" data-visible={detail ? 'true' : 'false'} role="status" aria-live="polite">
        {detail && (
          <>
            <span className="ex-peer-stage__detail-title">{detail.item.workItem.title}</span>
            <span className="ex-peer-stage__detail-meta ex-tabular" data-tone={detail.item.statusTone}>
              {detail.item.statusLabel}
              {' · '}
              {formatDurationLabel(Math.max(0, detail.item.workItem.updatedAt - detail.item.workItem.createdAt))}
            </span>
          </>
        )}
      </div>
    </div>
  )
}
